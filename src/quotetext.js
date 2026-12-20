// 文字版报价单（可直接复制到 WhatsApp / 微信 / 邮件发送）
// 硬性要求：全英文、绝不出现中文；主显示所选报价币种，人民币作为参考副显示；
// 排版简洁美观（WhatsApp *加粗*），只保留关键信息：单号日期、客户、贸易条款/付款、明细、合计、汇率、备注。
import { docItemCny, docFreightCny } from './db.js';
import { sanitizeDocEnglish } from './docenglish.js';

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

export function buildQuoteText(rawDoc, rawCompany = {}) {
  if (!rawDoc) return '';
  // 同步兜底清洗：即使调用方直接传入中文描述/国家/备注，也绝不输出中文
  const { doc, company } = sanitizeDocEnglish(rawDoc, rawCompany);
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

  const meta = [];
  if (doc.doc_no) meta.push(`Doc: ${doc.doc_no}`);
  if (fmtDate(doc.created_ts)) meta.push(`Date: ${fmtDate(doc.created_ts)}`);
  if (meta.length) lines.push(meta.join(' · '));
  if (doc.valid_until) lines.push(`${isPI && doc.valid_until === doc.payment ? 'Payment Terms' : 'Valid Until'}: ${doc.valid_until}`);

  const toName = [doc.customer_company, doc.customer_name].filter(Boolean).join(' / ');
  const toLines = [];
  if (toName) toLines.push(`*To:* ${toName}`);
  if (doc.customer_country) toLines.push(`Country: ${doc.customer_country}`);
  if (toLines.length) { lines.push(''); lines.push(...toLines); }

  const trade = [];
  trade.push(`Incoterm: ${doc.incoterm || 'FOB'}${doc.port ? ' ' + doc.port : ''}`);
  if (doc.payment) trade.push(`Payment: ${doc.payment}`);
  if (doc.lead_time) trade.push(`Lead Time: ${doc.lead_time}`);
  if (trade.length) { lines.push(''); lines.push(...trade); }

  lines.push('');
  lines.push('*ITEMS*');
  let subtotalCny = 0;
  items.forEach((it, i) => {
    const qty = Number(it.qty) || 0;
    const price = Number(it.price) || 0;
    const amount = qty * price;
    const cnyUnit = showCny ? docItemCny(it, doc) : null;
    const cnyLine = cnyUnit !== null ? cnyUnit * qty : null;
    if (cnyUnit !== null) subtotalCny += cnyLine;
    const title = `${it.desc || 'Item'}${it.spec ? ` — ${it.spec}` : ''}`;
    lines.push(`${i + 1}. *${title}*`);
    lines.push(`   Qty: ${qty} ${it.unit || 'pcs'} · Unit Price: ${money(price, cur, true)}${cnyUnit !== null ? ` (${cnyMoney(cnyUnit)})` : ''} · Amount: ${money(amount, cur)}${cnyLine !== null ? ` (${cnyMoney(cnyLine)})` : ''}`);
  });
  if (!items.length) lines.push('(No items)');

  const subtotal = Number(doc.subtotal) || 0;
  const freight = Number(doc.freight) || 0;
  const total = Number(doc.total) || 0;
  let freightCny = showCny ? docFreightCny(doc) : null;
  if (freightCny === null && showCny) freightCny = freight * rate;
  const totalCny = showCny ? subtotalCny + (Number(freightCny) || 0) : null;
  lines.push('');
  lines.push(`Subtotal: ${money(subtotal, cur)}${showCny ? ` (${cnyMoney(subtotalCny)})` : ''}`);
  if (freight > 0) lines.push(`Freight: ${money(freight, cur)}${freightCny !== null ? ` (${cnyMoney(freightCny)})` : ''}`);
  lines.push(`*TOTAL (${cur}): ${money(total, cur)}*${totalCny !== null ? ` (${cnyMoney(totalCny)})` : ''}`);
  if (showCny) lines.push(`Rate: 1 ${cur} = ${num(rate, 2, 4)} CNY`);

  if (doc.notes) { lines.push(''); lines.push(`*Remarks:* ${doc.notes}`); }
  lines.push('');
  lines.push(`${seller} · ${website} · China`);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}