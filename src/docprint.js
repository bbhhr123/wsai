// 打印版报价单 / 形式发票：全英文页面（含工具栏提示），绝不输出中文；支持一键复制全英文文字报价。
import { docItemCny, docFreightCny } from './db.js';
import { buildQuoteText } from './quotetext.js';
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
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

export function renderDocHtml(rawDoc, rawCompany = {}) {
  if (!rawDoc) return '';
  // 同步兜底清洗：直接调用本函数也不会输出任何中文（服务端路由会先做异步英文翻译再传进来）
  const { doc, company } = sanitizeDocEnglish(rawDoc, rawCompany);
  const isPI = doc.type === 'pi';
  const cur = String(doc.currency || 'USD').toUpperCase();
  const seller = company.name || 'ORIENT CARRY';
  const website = String(company.website || 'orientcarry.com').replace(/^https?:\/\//i, '');
  const items = Array.isArray(doc.items) ? doc.items : [];
  const rate = Number(doc.fx_rate) > 0 ? Number(doc.fx_rate) : 0;
  const baseCny = doc.base_currency === 'CNY' || items.some((it) => Number(it.price_cny) > 0);
  const showCny = baseCny && cur !== 'CNY' && rate > 0;
  const quoteText = buildQuoteText(doc, company);
  const safeQuoteJson = JSON.stringify(quoteText).replace(/</g, '\\u003c');

  let subtotalCny = 0;
  const rows = items.map((it, i) => {
    const qty = Number(it.qty) || 0;
    const price = Number(it.price) || 0;
    const amount = qty * price;
    const cnyUnit = showCny ? docItemCny(it, doc) : null;
    const cnyLine = cnyUnit !== null ? cnyUnit * qty : null;
    if (cnyUnit !== null) subtotalCny += cnyLine;
    return `<tr>
      <td class="num">${i + 1}</td>
      <td><strong>${esc(it.desc || `Item ${i + 1}`)}</strong>${it.spec ? `<div class="sub">${esc(it.spec)}</div>` : ''}</td>
      <td class="num">${qty} ${esc(it.unit || 'pcs')}</td>
      <td class="num">${esc(money(price, cur, true))}${cnyUnit !== null ? `<div class="sub">${esc(cnyMoney(cnyUnit))}</div>` : ''}</td>
      <td class="num">${esc(money(amount, cur))}${cnyLine !== null ? `<div class="sub">${esc(cnyMoney(cnyLine))}</div>` : ''}</td>
    </tr>`;
  }).join('');

  const subtotal = Number(doc.subtotal) || 0;
  const freight = Number(doc.freight) || 0;
  const total = Number(doc.total) || 0;
  let freightCny = showCny ? docFreightCny(doc) : null;
  if (freightCny === null && showCny) freightCny = freight * rate;
  const totalCny = showCny ? subtotalCny + (Number(freightCny) || 0) : null;

  const toName = [doc.customer_company, doc.customer_name].filter(Boolean).join(' / ');
  const title = isPI ? 'PROFORMA INVOICE' : 'QUOTATION';
  const validTrim = String(doc.valid_until || '').trim();
  const paymentTrim = String(doc.payment || '').trim();
  const validIsDate = /^\d{4}-\d{2}-\d{2}/.test(validTrim);
  const validLabel = isPI ? (validIsDate ? 'Valid Until' : 'Payment Terms') : 'Valid Until';
  const showValid = !!validTrim && !(isPI && validTrim === paymentTrim);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(doc.doc_no || '')}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #eef1f5; color: #1f2937; font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
  .toolbar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: center; padding: 12px 16px; background: #111827; color: #e5e7eb; }
  .toolbar button { cursor: pointer; border: 0; border-radius: 8px; padding: 9px 18px; font-size: 14px; font-weight: 600; background: #2563eb; color: #fff; }
  .toolbar button.ghost { background: #374151; }
  .toolbar button:hover { filter: brightness(1.08); }
  .hint { width: 100%; text-align: center; font-size: 12px; color: #9ca3af; }
  .sheet { max-width: 860px; margin: 22px auto 40px; background: #fff; border-radius: 12px; box-shadow: 0 10px 35px rgba(15, 23, 42, .12); padding: 38px 42px; }
  .head { display: flex; justify-content: space-between; gap: 20px; border-bottom: 3px solid #111827; padding-bottom: 18px; }
  .brand { font-size: 23px; font-weight: 800; letter-spacing: .4px; }
  .brand small { display: block; margin-top: 5px; font-size: 12px; font-weight: 500; color: #6b7280; letter-spacing: 0; }
  .doc-title { text-align: right; }
  .doc-title h1 { margin: 0 0 6px; font-size: 24px; letter-spacing: 1px; }
  .doc-title div { color: #4b5563; font-size: 13px; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; margin: 22px 0; }
  .box { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 14px; }
  .box h3 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: .8px; color: #6b7280; }
  .box div { margin: 2px 0; }
  .terms { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 0 0 18px; font-size: 13px; }
  .terms span b { margin-right: 4px; }
  .table-wrap { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; min-width: 560px; }
  th { text-align: left; background: #111827; color: #fff; padding: 10px 9px; font-size: 12px; letter-spacing: .4px; }
  th.num, td.num { text-align: right; white-space: nowrap; }
  td { border-bottom: 1px solid #e5e7eb; padding: 10px 9px; vertical-align: top; }
  .sub { color: #6b7280; font-size: 12px; margin-top: 2px; }
  .totals { width: 340px; max-width: 100%; margin: 16px 0 0 auto; }
  .totals .row { display: flex; justify-content: space-between; gap: 16px; padding: 5px 0; }
  .totals .grand { margin-top: 6px; padding: 11px 12px; background: #111827; color: #fff; border-radius: 8px; font-weight: 800; font-size: 16px; }
  .totals .cny { color: #6b7280; font-size: 12px; }
  .totals .grand .cny { color: #d1d5db; }
  .notes { margin-top: 20px; padding: 12px 14px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; white-space: pre-wrap; }
  .foot { margin-top: 26px; padding-top: 14px; border-top: 1px solid #e5e7eb; color: #6b7280; font-size: 12px; text-align: center; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none !important; }
    .sheet { margin: 0; max-width: none; box-shadow: none; border-radius: 0; padding: 18px 22px; }
    .table-wrap { overflow: visible; }
    table { min-width: 0; }
  }
  @media (max-width: 640px) {
    .sheet { margin: 10px; padding: 20px 16px; }
    .head, .meta { grid-template-columns: 1fr; display: block; }
    .doc-title { text-align: left; margin-top: 12px; }
    .box { margin-bottom: 10px; }
  }
</style>
</head>
<body>
<div class="toolbar">
  <button type="button" id="btnPrint">Print / Save as PDF</button>
  <button type="button" class="ghost" id="copyQuoteText">Copy Quote Text</button>
  <div class="hint">Tip: choose "Save as PDF" in the print dialog to save a file. Or click "Copy Quote Text" to paste into WhatsApp / email.</div>
</div>
<div class="sheet">
  <div class="head">
    <div class="brand">${esc(seller)}<small>${esc(website)} · China</small></div>
    <div class="doc-title">
      <h1>${esc(title)}</h1>
      <div>No: ${esc(doc.doc_no || '-')}</div>
      <div>Date: ${esc(fmtDate(doc.created_ts) || '-')}</div>
    </div>
  </div>

  <div class="meta">
    <div class="box">
      <h3>Bill To</h3>
      ${toName ? `<div><strong>${esc(toName)}</strong></div>` : ''}
      ${doc.customer_country ? `<div>${esc(doc.customer_country)}</div>` : ''}
      ${doc.customer_phone ? `<div>Tel: ${esc(doc.customer_phone)}</div>` : ''}
      ${doc.customer_email ? `<div>Email: ${esc(doc.customer_email)}</div>` : ''}
    </div>
    <div class="box">
      <h3>Trade Terms</h3>
      <div><b>Incoterm:</b> ${esc(doc.incoterm || 'FOB')}${doc.port ? ' · ' + esc(doc.port) : ''}</div>
      ${doc.payment ? `<div><b>Payment:</b> ${esc(doc.payment)}</div>` : ''}
      ${doc.lead_time ? `<div><b>Lead Time:</b> ${esc(doc.lead_time)}</div>` : ''}
      ${showValid ? `<div><b>${esc(validLabel)}:</b> ${esc(validTrim)}</div>` : ''}
      <div><b>Currency:</b> ${esc(cur)}</div>
    </div>
  </div>

  <div class="table-wrap">
  <table>
    <thead>
      <tr><th>#</th><th>Description</th><th class="num">Qty</th><th class="num">Unit Price</th><th class="num">Amount</th></tr>
    </thead>
    <tbody>${rows || '<tr><td colspan="5">No items</td></tr>'}</tbody>
  </table>
  </div>

  <div class="totals">
    <div class="row"><span>Subtotal</span><span>${esc(money(subtotal, cur))}${showCny ? `<div class="cny">${esc(cnyMoney(subtotalCny))}</div>` : ''}</span></div>
    ${freight > 0 ? `<div class="row"><span>Freight</span><span>${esc(money(freight, cur))}${freightCny !== null ? `<div class="cny">${esc(cnyMoney(freightCny))}</div>` : ''}</span></div>` : ''}
    <div class="row grand"><span>TOTAL (${esc(cur)})</span><span>${esc(money(total, cur))}${totalCny !== null ? `<div class="cny">${esc(cnyMoney(totalCny))}</div>` : ''}</span></div>
    ${showCny ? `<div class="row cny"><span>CNY reference · 1 ${esc(cur)} = ${esc(num(rate, 2, 4))} CNY</span><span></span></div>` : ''}
  </div>

  ${doc.notes ? `<div class="notes"><b>Remarks:</b> ${esc(doc.notes)}</div>` : ''}
  <div class="foot">Thank you for your business.</div>
</div>
<script>
const QUOTE_TEXT = ${safeQuoteJson};
document.getElementById('btnPrint').addEventListener('click', () => window.print());
document.getElementById('copyQuoteText').addEventListener('click', async () => {
  const btn = document.getElementById('copyQuoteText');
  const old = btn.textContent;
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(QUOTE_TEXT);
    else {
      const ta = document.createElement('textarea');
      ta.value = QUOTE_TEXT; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.left = '0'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.focus(); ta.select();
      try { ta.setSelectionRange(0, ta.value.length); } catch (err) {}
      document.execCommand('copy'); ta.remove();
    }
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = old; }, 1500);
  } catch (e) {
    btn.textContent = 'Copy failed - select manually';
    setTimeout(() => { btn.textContent = old; }, 2200);
  }
});
</script>
</body>
</html>`;
}