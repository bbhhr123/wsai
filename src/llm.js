// LLM 客户端：OpenAI 兼容 /chat/completions，支持多供应商（智谱 / 火山方舟豆包 / DeepSeek / 通义千问 / 自定义）
// 模型选择在后台“设置”里按用途分开：对话初筛用 llm_model_chat，翻译用 llm_model_translate
import { config } from './config.js';
import * as db from './db.js';
import { settingSpec, resolveSpec, fallbackSpec, thinkingEnabled } from './models.js';

function companyNameForPrompt() {
  try {
    const c = JSON.parse(db.getSetting('company') || '{}');
    return String(c.name || '').trim().slice(0, 60) || 'Orient Carry';
  } catch { return 'Orient Carry'; }
}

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

// —— 全局模型调用闸门：最多 4 个并发（可配 LLM_MAX_CONCURRENCY），排队上限 40；超出直接拒绝，防突发流量把内存/带宽打满 ——
const LLM_MAX_CONC = Number(process.env.LLM_MAX_CONCURRENCY || 4);
const LLM_MAX_QUEUE = Number(process.env.LLM_MAX_QUEUE || 40);
let llmActive = 0;
const llmWaiters = [];
function acquireSlot(timeoutMs = 30000, priority = false) {
  if (llmActive < LLM_MAX_CONC) { llmActive++; return Promise.resolve(); }
  if (llmWaiters.length >= LLM_MAX_QUEUE) return Promise.reject(new Error('模型调用排队已满，请稍后再试'));
  return new Promise((resolve, reject) => {
    const w = { resolve: null, timer: null };
    w.timer = setTimeout(() => {
      const i = llmWaiters.indexOf(w);
      if (i >= 0) llmWaiters.splice(i, 1); // 超时后把自己从队列移除，释放名额不丢
      reject(new Error('模型调用排队超时，请稍后再试'));
    }, timeoutMs);
    w.resolve = () => { clearTimeout(w.timer); resolve(); };
    // 人工发送/手动点翻译走优先队列，插到后台任务前面，避免被历史翻译/AI 任务排在后面等
    if (priority) llmWaiters.unshift(w); else llmWaiters.push(w);
  });
}
function releaseSlot() {
  const next = llmWaiters.shift();
  if (next) next.resolve(); else llmActive = Math.max(0, llmActive - 1);
}

// —— 翻译内存缓存（LRU，最多 2000 条，约 1~2MB）：同一句话不重复调模型；持久译文仍以数据库 messages.translated 为准 ——
const trCache = new Map();
const TR_CACHE_MAX = Number(process.env.TR_CACHE_MAX || 2000);
function cacheGet(k) {
  if (!trCache.has(k)) return undefined;
  const v = trCache.get(k); trCache.delete(k); trCache.set(k, v); return v;
}
function cacheSet(k, v) {
  if (trCache.size >= TR_CACHE_MAX) trCache.delete(trCache.keys().next().value);
  trCache.set(k, v);
}

// —— 深度思考参数适配（每个厂商字段不同，且默认必须主动关闭以省 token）——
const noThinkingFields = new Set(); // `${provider}|${model}`：接口不接受思考字段时记住，后续不再重复带
function zhipuThinkingKind(m) {
  if (!/^glm-/i.test(m)) return 'none';
  // 强制思考型（传 disabled 会直接报错）：GLM-5.4 / 5.3 / 5.3-Flash / 5.3-FlashX / 4.7 / 4.5V
  if (/^glm-(5\.4|5\.3|4\.7|4\.5v)/i.test(m)) return 'forced';
  // 可开关型：GLM-4.5 / 4.6 系列、GLM-5 / 5.1 / 5.2 / 5-Turbo 等
  if (/^glm-4\.(5|6)(-|$)/i.test(m) || /^glm-5([.-]|$)/i.test(m)) return 'toggle';
  return 'none';
}
function zhipuSupportsEffort(m) {
  return /^glm-5\.[2-9]/i.test(m); // 仅 GLM-5.2 及以上支持 reasoning_effort（low/high/max）
}
function applyThinking(body, ep, wantThinking, skipEffort = false) {
  const pid = ep.providerId;
  const m = String(ep.model || '').toLowerCase();
  const tag = `${pid}|${m}`;
  if (noThinkingFields.has(tag)) return;
  if (pid === 'zhipu') {
    const kind = zhipuThinkingKind(m);
    if (kind === 'forced') {
      // 强制思考模型不能传 disabled，只能 enabled + 最低推理力度，尽量省 token
      body.thinking = { type: 'enabled' };
      if (!skipEffort && zhipuSupportsEffort(m)) body.reasoning_effort = 'low';
    } else if (kind === 'toggle') {
      // 可开关模型若省略 thinking 字段，智谱默认开启思考 → 必须显式传 disabled 才真正关闭
      body.thinking = { type: wantThinking ? 'enabled' : 'disabled' };
      if (wantThinking && !skipEffort && zhipuSupportsEffort(m)) body.reasoning_effort = 'high';
    }
    return;
  }
  if (pid === 'ark') {
    // 火山方舟豆包 Seed 1.6 / 2.x：Chat API 用 thinking.type 控制，默认开启 → 关闭时必须显式 disabled
    if (/^doubao-seed-(1[.-]6|2([.-]|$))/i.test(m)) {
      body.thinking = { type: wantThinking ? 'enabled' : 'disabled' };
    }
    return;
  }
  if (pid === 'qwen') {
    // 阿里云百炼 OpenAI 兼容：混合思考模型用 enable_thinking 控制
    if (/^qwen/i.test(m)) body.enable_thinking = !!wantThinking;
    return;
  }
  // deepseek：deepseek-chat 本身不思考，deepseek-reasoner 思考无法关闭；custom：未知接口不强行加非标准字段
}
const THINK_ERR_RE = /thinking|reasoning_effort|enable_thinking|unknown.*(field|param)|unsupported.*(param|field)|invalid.*(param|field)|unrecognized|extraneous|extra.*field|不支持.*(参数|字段)|未知.*(参数|字段)|参数.*(错误|不支持)/i;

async function callOnce(ep, messages, opts = {}) {
  const { temperature = 0.3, maxTokens = 900, jsonMode = false, thinking = false, priority = false } = opts;
  const wantThinking = thinking === true || thinking === 'enabled' || thinking === '1';
  const timeoutMs = Math.max(3000, Number(opts.timeoutMs) || config.llm.timeoutMs || 45000);
  await acquireSlot(30000, priority);
  try {
    for (let attempt = 0; ; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        let skipEffort = false;
        let stripThinking = false;
        for (let paramTry = 0; ; paramTry++) {
          const body = { model: ep.model, messages, temperature, max_tokens: maxTokens };
          if (jsonMode) body.response_format = { type: 'json_object' };
          if (!stripThinking) applyThinking(body, ep, wantThinking, skipEffort);
          const base = ep.baseUrl.replace(/\/+$/, '');
          const urls = [`${base}/chat/completions`];
          // 自定义接口常见两种填法：https://host/v1 或 https://host；根地址先试原路径，返回 HTML/404 时自动兼容 /v1
          if (ep.providerId === 'custom' && !/\/v\d+$/i.test(base)) urls.push(`${base}/v1/chat/completions`);
          let resp;
          let data = null;
          for (let ui = 0; ui < urls.length; ui++) {
            resp = await fetch(urls[ui], {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${ep.apiKey}`,
              },
              body: JSON.stringify(body),
              signal: ctrl.signal,
            });
            data = await resp.json().catch(() => null);
            if (ui < urls.length - 1 && (resp.status === 404 || resp.status === 405 || (resp.ok && !data))) continue;
            break;
          }
          data = data || {};
          if (!resp.ok) {
            const msg = data?.error?.message || `HTTP ${resp.status}`;
            // 个别模型/接口不接受思考字段：先去掉 reasoning_effort 重试，再去掉 thinking/enable_thinking 重试，并记住该模型
            const hasThinkField = 'thinking' in body || 'enable_thinking' in body || 'reasoning_effort' in body;
            if (resp.status >= 400 && resp.status < 500 && hasThinkField && paramTry < 2 && THINK_ERR_RE.test(String(msg))) {
              if ('reasoning_effort' in body) { skipEffort = true; continue; }
              if (!stripThinking) { stripThinking = true; noThinkingFields.add(`${ep.providerId}|${String(ep.model || '').toLowerCase()}`); continue; }
            }
            const err = new Error(msg);
            err.status = resp.status;
            err.auth = resp.status === 401 || resp.status === 403 || /令牌|token.*(expired|invalid)|invalid.*(api.?key|token)|unauthori[sz]ed|authentication/i.test(String(msg));
            throw err;
          }
          const content = stripReasoning(data?.choices?.[0]?.message?.content || '');
          if (!content) {
            const err = new Error('模型返回空内容');
            err.empty = true;
            throw err;
          }
          return content;
        }
      } catch (e) {
        // 限流(429)/服务端 5xx 偶发失败：等 0.8 秒自动重试一次
        const retryable = e?.status === 429 || (e?.status >= 500 && e?.status < 600);
        if (attempt === 0 && retryable) { await new Promise((r) => setTimeout(r, 800)); continue; }
        throw e;
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    releaseSlot();
  }
}

/** 直接按解析好的端点调用（用于“测试模型”） */
export async function chatDirect(ep, messages, opts = {}) {
  return callOnce(ep, messages, opts);
}

// 认证失败 Key 冷却表（10 分钟）：避免每次翻译/建议都拿坏 Key 先撞一次墙，拖慢全流程
const badKeyUntil = new Map();
const KEY_COOLDOWN_MS = 10 * 60 * 1000;
function keyTag(ep) {
  const k = String(ep.apiKey || '');
  return `${ep.providerId}|${ep.model}|${k.slice(-6)}:${k.length}`;
}
function keyCooling(ep) {
  const u = badKeyUntil.get(keyTag(ep)) || 0;
  return u > Date.now();
}
function markBadKey(ep) {
  const k = String(ep.apiKey || '');
  if (k.length > 8) badKeyUntil.set(keyTag(ep), Date.now() + KEY_COOLDOWN_MS);
  if (badKeyUntil.size > 200) badKeyUntil.clear();
}

/** 把解析好的端点展开成「模型 × 候选 Key」调用序列，自动跳过冷却中的坏 Key */
function buildAttempts(primary, fb) {
  const eps = [primary];
  if (fb && fb.spec !== primary.spec) eps.push(fb);
  const out = [];
  for (const ep of eps) {
    const keys = Array.isArray(ep.apiKeys) && ep.apiKeys.length ? ep.apiKeys : [ep.apiKey];
    for (const k of keys) {
      if (!k) continue;
      const e = { ...ep, apiKey: k };
      if (!keyCooling(e)) out.push(e);
    }
  }
  return out;
}

/** 调模型：purpose='chat'（初筛对话，默认）或 'translate'（翻译）；主模型失败自动切备用模型/备用 Key */
export async function chat(messages, opts = {}) {
  const { purpose = 'chat', ...rest } = opts;
  const spec = settingSpec(purpose);
  const primary = resolveSpec(spec);
  if (!primary) {
    const err = new Error(`模型未配置或缺少 API Key：${spec || '(空)'}`);
    err.fatal = true;
    throw err;
  }
  // 主模型失败时按设置里选择的备用模型切换（未设置备用模型则只重试同供应商其它 Key）；翻译始终关闭深度思考
  const fb = fallbackSpec(purpose);
  const attempts = buildAttempts(primary, fb);
  if (!attempts.length) {
    const err = new Error('模型服务认证失败，请检查设置中的 API Key');
    err.fatal = true;
    throw err;
  }
  const isTranslate = purpose === 'translate';
  const callOpts = isTranslate
    ? { timeoutMs: 16000, ...rest, thinking: false }
    : { ...rest, thinking: thinkingEnabled() };
  let lastErr = null;
  let authFailed = false;
  for (let i = 0; i < attempts.length; i++) {
    const ep = attempts[i];
    try {
      return await callOnce(ep, messages, callOpts);
    } catch (e) {
      lastErr = e;
      // 某些模型不支持 response_format=json_object：先按同模型去掉 json 模式再试一次
      if (rest.jsonMode && /response_format|json_object|json mode|不支持/i.test(String(e.message || ''))) {
        try {
          return await callOnce(ep, messages, { ...callOpts, jsonMode: false });
        } catch (e1b) { lastErr = e1b; }
      }
      if (lastErr?.auth) {
        authFailed = true;
        markBadKey(ep);
        console.warn(`[llm] ${ep.spec} Key 尾号 ${String(ep.apiKey).slice(-4)} 认证失败，自动切换下一个 Key/模型`);
        continue;
      }
      if (i + 1 < attempts.length) {
        console.warn(`[llm] ${ep.spec} 失败(${String(lastErr?.message || '').slice(0, 80)})，自动切换备用`);
      }
    }
  }
  const finalErr = new Error(authFailed
    ? '模型服务认证失败，请检查设置中的 API Key'
    : (isTranslate ? '翻译服务暂时不可用，请稍后重试' : String(lastErr?.message || '模型服务暂时不可用，请稍后重试')));
  finalErr.fatal = true;
  finalErr.cause = lastErr;
  throw finalErr;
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
export async function translateToZh(text, opts = {}) {
  const t = String(text || '').trim();
  if (!t) return '';
  if (/^[\u4e00-\u9fff\s\d\p{P}]+$/u.test(t)) return t; // 本来就是中文
  const ck = `zh:${t}`;
  const hit = cacheGet(ck);
  if (hit !== undefined) return hit;
  const out = await chat(
    [
      { role: 'system', content: `你是资深外贸商务翻译（箱包/皮具 B2B 出口，中国工厂与海外买家的 WhatsApp 日常沟通）。把用户消息准确、自然地翻译成简体中文。
要求：
1. 完整保留原意、语气强弱与礼貌程度，不增译、不漏译、不解释、不回答消息内容。
2. 数字、价格、MOQ、数量、尺寸、材质、型号、交期、付款方式、贸易术语（FOB/CIF/DDP/DAP/EXW）、公司名、人名、地名、链接、@提及、emoji 原样保留；MOQ、OEM、ODM、pcs 等术语可按行业习惯保留或加简短中文说明。
3. 口语、缩写与网络用语（u、pls、thx、asap、btw、kindly 等）按真实商务含义自然翻译，不生硬直译。
4. 混合语言消息按整体语义翻译成通顺中文。
5. 只输出简体中文译文本身，不要引号、语言标签、解释、备注或 Markdown。` },
      { role: 'user', content: t },
    ],
    { temperature: 0.1, maxTokens: 500, purpose: 'translate', priority: !!opts.priority }
  );
  const r = out.trim();
  if (r) cacheSet(ck, r);
  return r;
}

/** 识别语言 + 翻译成简体中文（历史消息按需翻译用），返回 { zh, lang } */
export async function translateInbound(text, opts = {}) {
  const t = String(text || '').trim();
  if (!t) return { zh: '', lang: '' };
  if (/^[\u4e00-\u9fff\s\d\p{P}]+$/u.test(t)) return { zh: t, lang: 'zh' };
  const ck = `inb:${t}`;
  const hit = cacheGet(ck);
  if (hit !== undefined) return hit;
  let res;
  try {
    const out = await chat(
      [
        { role: 'system', content: `你是资深外贸商务翻译（箱包/皮具 B2B 出口，WhatsApp 客户沟通）。先识别用户消息的主要语言，再翻译成准确、自然、通顺的简体中文。
要求：
1. 完整保留原意、语气强弱与礼貌程度，不增译、不漏译、不解释、不回答消息内容。
2. 数字、价格、MOQ、数量、尺寸、材质、型号、交期、付款方式、贸易术语（FOB/CIF/DDP/DAP/EXW）、公司名、人名、地名、链接、@提及、emoji 原样保留；MOQ、OEM、ODM、pcs 等术语可按行业习惯保留或加简短中文说明。
3. 口语、缩写与网络用语（u、pls、thx、asap、btw、kindly 等）按真实商务含义自然翻译，不生硬直译。
4. 混合语言消息按整体语义翻译成通顺中文；原文若主要是中文，lang 填 "zh" 且 zh 原样返回。
5. 只输出一个严格合法的 JSON 对象：{"lang":"ISO 639-1 语言代码，如 en/es/fr/ar/pt/ru/de/it/tr/id/vi/th","zh":"简体中文译文"}；不要 Markdown、不要代码块、不要额外说明。` },
        { role: 'user', content: t },
      ],
      { temperature: 0.1, maxTokens: 600, purpose: 'translate', jsonMode: true, priority: !!opts.priority }
    );
    const j = extractJson(out);
    if (j && j.zh) res = { zh: String(j.zh).trim(), lang: String(j.lang || '').toLowerCase().slice(0, 5) };
    else res = { zh: out.trim(), lang: '' };
  } catch (e) {
    // 认证/未配置类错误切普通翻译也一样会失败，直接抛出真实原因，避免双倍等待
    if (e?.fatal || e?.auth) throw e;
    const zh = await translateToZh(t, opts).catch(() => '');
    res = { zh, lang: '' };
  }
  if (res.zh) cacheSet(ck, res);
  return res;
}

/** 中文/英文 → 客户语言（用于你在后台打字后自动翻译发送） */
export async function translateToLang(text, langCode, opts = {}) {
  const t = String(text || '').trim();
  if (!t) return '';
  const target = langName(langCode);
  if (langCode === 'zh') return t;
  // 纯英文且目标英文 → 原样（不调模型，秒发）
  if (langCode === 'en' && !/[\u4e00-\u9fff]/.test(t)) return t;
  // 输入本身不含中文（如直接打英文/俄文）且与目标语言相同也可跳过：简单按目标语言字符集判断
  if (langCode === 'ru' && !/[\u4e00-\u9fff]/.test(t) && /[\u0400-\u04ff]/.test(t)) return t;
  if (langCode === 'ar' && !/[\u4e00-\u9fff]/.test(t) && /[\u0600-\u06ff]/.test(t)) return t;
  const ck = `out:${langCode}:${t}`;
  const hit = cacheGet(ck);
  // 防缓存污染：目标语言非中文时，含中文的译文绝不回用（可能是模型误输出后写入的脏缓存）
  if (hit !== undefined && (langCode === 'zh' || !/[\u3400-\u9fff]/.test(hit))) return hit;
  const out = await chat(
    [
      { role: 'system', content: `你是 ${companyNameForPrompt()} 的资深外贸业务翻译（箱包/皮具 OEM/ODM 出口），把销售消息翻译成 ${target}，用于 WhatsApp 商务沟通。
要求：
1. 准确传达原意、数字、价格、MOQ、数量、尺寸、材质、型号、交期、付款方式、贸易术语（FOB/CIF/DDP/DAP/EXW）、公司名、人名、链接、@提及、emoji，不增译、不漏译、不擅自添加承诺或营销话术。
2. 使用 ${target} 中地道、礼貌、自然的商务 WhatsApp 语气；中文口语按母语习惯意译，不逐字硬译；篇幅与原文基本一致。
3. 保留换行、列表、emoji 与 @ 格式；用户若已是 ${target} 原文则原样输出。
4. 只输出翻译后的消息正文，不要引号、解释、语言标签、备注或 Markdown。` },
      { role: 'user', content: t },
    ],
    { temperature: 0.15, maxTokens: 500, purpose: 'translate', priority: !!opts.priority }
  );
  const r = out.trim();
  // 译文仍含中文（目标语言不是中文）时不写缓存，避免脏缓存导致后续重复发中文
  if (r && (langCode === 'zh' || !/[\u3400-\u9fff]/.test(r))) cacheSet(ck, r);
  return r;
}

/** 预热翻译缓存：AI 回复建议已带目标语言译文，用户点击后发送可直接命中缓存秒发 */
export function primeTranslateCache(langCode, zhText, targetText) {
  const lang = String(langCode || 'en').toLowerCase().trim() || 'en';
  const zh = String(zhText || '').trim();
  const target = String(targetText || '').trim();
  if (!zh || !target) return;
  if (lang !== 'zh' && /[\u3400-\u9fff]/.test(target)) return; // 脏译文不预热
  cacheSet(`out:${lang}:${zh}`, target);
  if (lang === 'en') cacheSet(`out:en:${zh}`, target);
}

/** 附加翻译缓存（AI 代理回复成稿时用，避免重新翻译） */
export function primeZhCache(sourceText, zhText) {
  const s = String(sourceText || '').trim();
  const z = String(zhText || '').trim();
  if (s && z) cacheSet(`zh:${s}`, z);
}