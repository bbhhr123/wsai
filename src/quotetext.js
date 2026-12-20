// 文字版报价单（可直接复制到 WhatsApp / 微信 / 邮件发送）
// 主显示所选报价币种，人民币作为参考副显示；排版使用 WhatsApp 友好的 *加粗* 与对齐符号。
import { docItemCny, docFreightCny } from './db.js';

const SYMBOL = { USD: '$', EUR: '€', GBP: '£', CNY: '¥', JPY: '¥', HKD: 'HK$', AUD: 'A$', CAD: 'C$', SGD: 'S$' };

function num(n, min = 2, max = 2) {
  return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: min, maximumFractionDigits: max });
}
function money(n, cur, unit = false) {
  const sym = SYMBOL[cur] || '';
  const v = num(n, 2, unit ? 4 : 2);
  return sym ? `${sym}${v}` : `${cur} ${v}`;
}
function cnyMoney(n) {
  return `¥${num(n, 2, 2)}`;
}
function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts); const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function buildQuoteText(doc, company = {}) {
  if (!doc) return '';
  const isPI = doc.type === 'pi';
  const cur = String(doc.currency || 'USD').toUpperCase();
  const seller = company.name || 'ORIENT CARRY';
  const website = String(company.website || 'orientcarry.com').replace(/^https?:\/\//i, '');
  const items = Array.isArray(doc.items) ? doc.items : [];
  const rate = Number(doc.fx_rate) > 0 ? Number(doc.fx_rate) : 0;
  const baseCny = doc.base_currency === 'CNY' || items.some((it) => Number(it.price_cny) > 0);
  const showCny = baseCny && cur !== 'CNY' && rate > 0;

  const lines = [];
  lines.push(`*${isPI ? 'PROFORMA INVOICE' : 'QUOTATION'}*`);
  lines.push(`*${seller}*`);
  lines.push('');
  lines.push(`Doc No: ${doc.doc_no || '-'}`);
  lines.push(`Date: ${fmtDate(doc.created_ts) || '-'}`);
  if (doc.valid_until) lines.push(`${isPI ? 'Payment Terms' : 'Valid Until'}: ${doc.valid_until}`);
  lines.push('');
  const toName = [doc.customer_company, doc.customer_name].filter(Boolean).join(' / ');
  if (toName) lines.push(`*To:* ${toName}`);
  if (doc.customer_phone) lines.push(`Tel: ${doc.customer_phone}`);
  if (doc.customer_email) lines.push(`Email: ${doc.customer_email}`);
  if (doc.customer_country) lines.push(`Country: ${doc.customer_country}`);
  lines.push('');
  lines.push(`*Incoterm:* ${doc.incoterm || 'FOB'}${doc.port ? ' ' + doc.port : ''}`);
  if (doc.payment) lines.push(`*Payment:* ${doc.payment}`);
  if (doc.lead_time) lines.push(`*Lead Time:* ${doc.lead_time}`);
  lines.push('');
  lines.push('────────────────────');
  lines.push('*ITEMS*');
  lines.push('────────────────────');

  let subtotalCny = 0;
  items.forEach((it, i) => {
    const qty = Number(it.qty) || 0;
    const price = Number(it.price) || 0;
    const amount = qty * price;
    const cnyUnit = showCny ? docItemCny(it, doc) : null;
    const cnyLine = cnyUnit !== null ? cnyUnit * qty : null;
    if (cnyUnit !== null) subtotalCny += cnyLine;
    lines.push('');
    lines.push(`*${i + 1}. ${it.desc || 'Item'}*`);
    if (it.spec) lines.push(`   ${it.spec}`);
    lines.push(`   Qty: ${qty} ${it.unit || 'pcs'}`);
    lines.push(`   Unit Price: ${money(price, cur, true)}${cnyUnit !== null ? `  (${cnyMoney(cnyUnit)})` : ''}`);
    lines.push(`   Amount: ${money(amount, cur)}${cnyLine !== null ? `  (${cnyMoney(cnyLine)})` : ''}`);
  });
  if (!items.length) lines.push('(No items)');
  lines.push('');
  lines.push('────────────────────');
  const subtotal = Number(doc.subtotal) || 0;
  const freight = Number(doc.freight) || 0;
  const total = Number(doc.total) || 0;
  let freightCny = showCny ? docFreightCny(doc) : null;
  if (freightCny === null && showCny) freightCny = freight * rate;
  const line = (label, val, cny) => lines.push(`${label}: ${money(val, cur)}${cny !== null && cny !== undefined ? `  (${cnyMoney(cny)})` : ''}`);
  line('Subtotal', subtotal, showCny ? subtotalCny : null);
  line('Freight', freight, freightCny);
  const totalCny = showCny ? subtotalCny + (Number(freightCny) || 0) : null;
  lines.push(`*TOTAL (${cur}): ${money(total, cur)}*${totalCny !== null ? `  (${cnyMoney(totalCny)})` : ''}`);
  if (showCny) {
    lines.push(`Rate: 1 ${cur} = ${num(rate, 2, 4)} CNY${doc.fx_source ? ` · ${doc.fx_source}` : ''}`);
    lines.push(`CNY reference at fixed rate above.`);
  }
  if (doc.notes) {
    lines.push('');
    lines.push(`*Remarks:* ${doc.notes}`);
  }
  lines.push('');
  lines.push('────────────────────');
  lines.push(`${seller} · ${website} · China`);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}