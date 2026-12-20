// 汇率服务：open.er-api.com 免费接口（无需 Key），内存缓存 10 分钟 + 数据库缓存 6 小时，失败回退内置近似汇率
import * as db from './db.js';

export const CURRENCY_LIST = [
  'USD', 'CNY', 'EUR', 'GBP', 'AUD', 'CAD', 'JPY', 'KRW', 'HKD', 'SGD', 'NZD', 'AED', 'SAR', 'MXN', 'BRL',
  'RUB', 'INR', 'IDR', 'MYR', 'THB', 'VND', 'PHP', 'TRY', 'ZAR', 'NGN', 'PLN', 'SEK', 'CHF', 'ARS', 'CLP',
  'COP', 'PEN', 'EGP', 'ILS', 'PKR', 'BDT', 'KZT', 'UAH', 'CZK', 'HUF', 'RON', 'DKK', 'NOK',
];

// 兜底近似汇率（仅在接口与缓存都拿不到时使用，页面会标注 fallback）
const FALLBACK = {
  USD: 1, CNY: 7.15, EUR: 0.92, GBP: 0.78, AUD: 1.52, CAD: 1.37, JPY: 150, KRW: 1380, HKD: 7.8, SGD: 1.34,
  NZD: 1.65, AED: 3.67, SAR: 3.75, MXN: 17.5, BRL: 5.2, RUB: 92, INR: 84, IDR: 15800, MYR: 4.45, THB: 34,
  VND: 25200, PHP: 57, TRY: 34.5, ZAR: 18, NGN: 1600, PLN: 4.0, SEK: 10.8, CHF: 0.88, ARS: 1000, CLP: 950,
  COP: 4200, PEN: 3.7, EGP: 48, ILS: 3.7, PKR: 278, BDT: 118, KZT: 480, UAH: 41, CZK: 23.5, HUF: 370, RON: 4.6,
  DKK: 6.9, NOK: 10.8,
};

let mem = null;

export async function getFx(force = false) {
  const now = Date.now();
  if (!force && mem && now - mem.ts < 10 * 60 * 1000) return mem;
  let cached = null;
  try { cached = JSON.parse(db.getSetting('fx_cache') || 'null'); } catch {}
  if (!force && cached && cached.rates && now - cached.ts < 6 * 3600 * 1000) { mem = cached; return mem; }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const resp = await fetch('https://open.er-api.com/v6/latest/USD', { signal: ctrl.signal });
    clearTimeout(timer);
    const data = await resp.json().catch(() => null);
    if (data && data.result === 'success' && data.rates) {
      const rates = {};
      for (const c of CURRENCY_LIST) if (data.rates[c]) rates[c] = data.rates[c];
      const out = { base: 'USD', rates, ts: now, source: 'open.er-api.com', updated: data.time_last_update_utc || '' };
      try { db.setSetting('fx_cache', JSON.stringify(out)); } catch {}
      mem = out;
      return out;
    }
  } catch (e) { console.warn('[fx] 拉取汇率失败:', e.message); }
  if (cached && cached.rates) { mem = cached; return { ...cached, source: `${cached.source || 'cache'}(缓存)` }; }
  return { base: 'USD', rates: FALLBACK, ts: now, source: 'fallback', updated: '' };
}