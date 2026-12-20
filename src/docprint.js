// 单证打印页：报价单（QUOTATION）/ 形式发票（PROFORMA INVOICE），A4 打印样式，浏览器可直接「打印 → 另存为 PDF」
import { docItemCny, docFreightCny } from './db.js';
import { buildQuoteText } from './quotetext.js';

const SYMBOL = { USD: '$', EUR: '€', GBP: '£', CNY: '¥', JPY: '¥', HKD: 'HK$', AUD: 'A$', CAD: 'C$', SGD: 'S$', AED: 'AED ', SAR: 'SAR ' };

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtNum(n, min = 2, max = 2) {
  return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: min, maximumFractionDigits: max });
}
function money(n, cur) {
  const sym = SYMBOL[cur] || '';
  const v = fmtNum(n, 2, 2);
  return sym ? `${sym}${v}` : `${cur} ${v}`;
}
function unitMoney(n, cur) {
  const sym = SYMBOL[cur] || '';
  const v = fmtNum(n, 2, 4);
  return sym ? `${sym}${v}` : `${cur} ${v}`;
}
function cnyMoney(n) { return `¥${fmtNum(n, 2, 2)}`; }
function fmtDate(ts) {
  if (!ts) return '-';
  const d = new Date(ts); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function renderDocHtml(doc, company = {}) {
  const isPI = doc.type === 'pi';
  const title = isPI ? 'PROFORMA INVOICE' : 'QUOTATION';
  const seller = company.name || 'ORIENT CARRY';
  const website = String(company.website || 'orientcarry.com').replace(/^https?:\/\//i, '');
  const cur = doc.currency || 'USD';
  const items = Array.isArray(doc.items) ? doc.items : [];
  const fxRate = Number(doc.fx_rate) || 0;
  const showCny = doc.base_currency === 'CNY' && cur !== 'CNY' && fxRate > 0;
  const rows = items.map((it, i) => {
    const cny = showCny ? docItemCny(it, doc) : null;
    const qty = Number(it.qty) || 0;
    const amount = qty * (Number(it.price) || 0);
    return `
    <tr>
      <td class="c">${i + 1}</td>
      <td><b>${esc(it.desc)}</b>${it.spec ? `<div class="spec">${esc(it.spec)}</div>` : ''}</td>
      <td class="r">${qty}</td>
      <td class="c">${esc(it.unit || 'pcs')}</td>
      <td class="r">${unitMoney(it.price, cur)}${cny !== null ? `<div class="cny">(${cnyMoney(cny)})</div>` : ''}</td>
      <td class="r">${money(amount, cur)}${cny !== null ? `<div class="cny">(${cnyMoney(cny * qty)})</div>` : ''}</td>
    </tr>`;
  }).join('');
  const emptyRows = items.length ? '' : `<tr><td colspan="6" class="empty">No items</td></tr>`;
  const validLabel = isPI ? 'Payment Terms' : 'Valid Until';
  const validValue = doc.valid_until || (isPI ? doc.payment : '-');
  const freightCny = showCny ? docFreightCny(doc) : null;
  const subtotalCny = showCny ? items.reduce((s, it) => s + (Number(docItemCny(it, doc)) || 0) * (Number(it.qty) || 0), 0) : null;
  const totalCny = showCny ? (Number(subtotalCny) || 0) + (Number(freightCny) || 0) : null;
  const quoteTextJson = JSON.stringify(buildQuoteText(doc, company)).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title} ${esc(doc.doc_no)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, "Helvetica Neue", sans-serif; color: #182025; margin: 0; background: #eef1f3; }
  .toolbar { text-align: center; padding: 14px; }
  .toolbar button { background: #1f8f5b; color: #fff; border: 0; border-radius: 8px; padding: 9px 22px; font-size: 14px; cursor: pointer; }
  .toolbar button + button { margin-left: 8px; background: #2d6cdf; }
  .toolbar span { color: #667; font-size: 12.5px; margin-left: 10px; }
  .page { width: 210mm; min-height: 297mm; margin: 0 auto 24px; background: #fff; padding: 16mm 14mm 12mm; box-shadow: 0 2px 14px rgba(0,0,0,.14); }
  .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #1f8f5b; padding-bottom: 10px; }
  .brand { font-size: 24px; font-weight: 800; letter-spacing: .6px; color: #143d2b; }
  .brand small { display: block; font-size: 11px; font-weight: 500; color: #5a6b63; letter-spacing: 0; margin-top: 3px; }
  .doctitle { text-align: right; }
  .doctitle h1 { margin: 0; font-size: 25px; letter-spacing: 2px; color: #143d2b; }
  .doctitle div { color: #667; font-size: 12px; margin-top: 4px; }
  .parties { display: flex; justify-content: space-between; gap: 20px; margin: 16px 0 10px; }
  .box { flex: 1; font-size: 12.5px; line-height: 1.55; }
  .box .lbl { font-size: 10.5px; text-transform: uppercase; letter-spacing: 1px; color: #7b8a84; margin-bottom: 3px; }
  .box b { font-size: 13.5px; }
  table.meta { border-collapse: collapse; font-size: 12px; min-width: 240px; }
  table.meta td { border: 1px solid #cfd8d4; padding: 4px 8px; }
  table.meta td:first-child { background: #f3f7f5; color: #4a5b54; white-space: nowrap; }
  table.items { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 12.5px; }
  table.items th { background: #1f8f5b; color: #fff; padding: 7px 7px; text-align: left; font-weight: 600; font-size: 11.5px; letter-spacing: .3px; }
  table.items td { border-bottom: 1px solid #dde5e1; padding: 7px; vertical-align: top; }
  table.items tr:nth-child(even) td { background: #fafcfb; }
  .r { text-align: right; white-space: nowrap; } .c { text-align: center; white-space: nowrap; }
  .spec { color: #6a7a73; font-size: 11px; margin-top: 2px; }
  .cny { color: #5a6b63; font-size: 10.5px; margin-top: 2px; }
  .empty { text-align: center; color: #8a9a93; padding: 18px; }
  .totals { display: flex; justify-content: flex-end; margin-top: 12px; }
  table.tot { border-collapse: collapse; font-size: 12.5px; min-width: 250px; }
  table.tot td { padding: 5px 10px; border-bottom: 1px solid #e3eae6; }
  table.tot td:last-child { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  table.tot tr.grand td { font-size: 15px; font-weight: 800; color: #143d2b; border-top: 2px solid #1f8f5b; border-bottom: 2px solid #1f8f5b; padding: 8px 10px; }
  .terms { margin-top: 16px; font-size: 12px; line-height: 1.65; }
  .terms h3 { font-size: 12px; letter-spacing: 1px; color: #143d2b; margin: 0 0 4px; text-transform: uppercase; }
  .terms p { margin: 2px 0; }
  .sign { display: flex; justify-content: space-between; gap: 40px; margin-top: 34px; font-size: 12px; }
  .sign div { flex: 1; border-top: 1px solid #9fb0a8; padding-top: 5px; color: #4a5b54; }
  .foot { margin-top: 26px; text-align: center; color: #8a9a93; font-size: 10.5px; border-top: 1px solid #e3eae6; padding-top: 8px; }
  @page { size: A4; margin: 0; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none; }
    .page { width: auto; min-height: auto; margin: 0; box-shadow: none; padding: 14mm 13mm; }
    table.items th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    table.items tr:nth-child(even) td { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style></head>
<body>
<div class="toolbar"><button onclick="window.print()">打印 / 另存为 PDF</button><button id="copyQuoteBtn" onclick="copyQuoteText()">一键复制文字报价</button><span id="copyHint">在打印窗口里把「目标打印机」选为「另存为 PDF」即可保存文件；复制后可发 WhatsApp</span></div>
<div class="page">
  <div class="top">
    <div class="brand">${esc(seller)}<small>Bags &amp; Luggage Manufacturer · OEM / ODM · China</small></div>
    <div class="doctitle"><h1>${title}</h1><div>Doc No.: ${esc(doc.doc_no)}</div></div>
  </div>

  <div class="parties">
    <div class="box">
      <div class="lbl">Seller</div>
      <b>${esc(seller)}</b><br>
      Address: China<br>
      Website: ${esc(website)}
    </div>
    <div class="box">
      <div class="lbl">Bill To</div>
      ${doc.customer_company ? `<b>${esc(doc.customer_company)}</b><br>` : ''}
      ${doc.customer_name ? `Attn: ${esc(doc.customer_name)}<br>` : (!doc.customer_company ? '<b>-</b><br>' : '')}
      ${doc.customer_phone ? `Tel: ${esc(doc.customer_phone)}<br>` : ''}
      ${doc.customer_email ? `Email: ${esc(doc.customer_email)}<br>` : ''}
      ${doc.customer_country ? `${esc(doc.customer_country)}` : ''}
    </div>
    <table class="meta">
      <tr><td>Date</td><td>${fmtDate(doc.created_ts)}</td></tr>
      <tr><td>${validLabel}</td><td>${esc(validValue || '-')}</td></tr>
      <tr><td>Incoterm</td><td>${esc(doc.incoterm || '-')}${doc.port ? ' · ' + esc(doc.port) : ''}</td></tr>
      <tr><td>Currency</td><td>${esc(cur)}${showCny ? ` · 1 ${esc(cur)} = ${fmtNum(fxRate, 2, 4)} CNY` : ''}</td></tr>
    </table>
  </div>

  <table class="items">
    <thead><tr><th class="c" style="width:28px">#</th><th>Description</th><th class="r" style="width:62px">Qty</th><th class="c" style="width:46px">Unit</th><th class="r" style="width:88px">Unit Price</th><th class="r" style="width:96px">Amount</th></tr></thead>
    <tbody>${rows}${emptyRows}</tbody>
  </table>

  <div class="totals"><table class="tot">
    <tr><td>Subtotal</td><td>${money(doc.subtotal, cur)}${showCny ? `<div class="cny">(${cnyMoney(subtotalCny)})</div>` : ''}</td></tr>
    <tr><td>Freight</td><td>${money(doc.freight, cur)}${showCny && freightCny !== null ? `<div class="cny">(${cnyMoney(freightCny)})</div>` : ''}</td></tr>
    <tr class="grand"><td>Total (${esc(cur)})</td><td>${money(doc.total, cur)}${showCny ? `<div class="cny">(${cnyMoney(totalCny)})</div>` : ''}</td></tr>
  </table></div>

  <div class="terms">
    <h3>Terms &amp; Conditions</h3>
    <p><b>Payment:</b> ${esc(doc.payment || '100% before shipment')}</p>
    <p><b>Lead Time:</b> ${esc(doc.lead_time || 'To be confirmed')}</p>
    <p><b>Incoterm:</b> ${esc(doc.incoterm || 'FOB')}${doc.port ? ` ${esc(doc.port)}` : ''}</p>
    ${doc.notes ? `<p><b>Remarks:</b> ${esc(doc.notes).replace(/\n/g, '<br>')}</p>` : ''}
  </div>

  <div class="sign">
    <div>Seller: ${esc(seller)}<br><br>Authorized Signature</div>
    <div>Buyer: ${esc(doc.customer_company || doc.customer_name || '')}<br><br>Confirmed &amp; Accepted Signature</div>
  </div>
  <div class="foot">${esc(seller)} · Address: China · ${esc(website)} · All prices in ${esc(cur)}${showCny ? ` · CNY reference at 1 ${esc(cur)} = ${fmtNum(fxRate, 2, 4)} CNY` : ''}</div>
</div>
<script>
const QUOTE_TEXT = ${quoteTextJson};
async function copyQuoteText() {
  const hint = document.getElementById('copyHint');
  const done = () => { if (hint) hint.textContent = '已复制文字报价，可直接粘贴到 WhatsApp 发送'; };
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(QUOTE_TEXT); done(); return; }
  } catch (e) {}
  const ta = document.createElement('textarea');
  ta.value = QUOTE_TEXT; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.focus(); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
  ta.remove();
  if (ok) done(); else if (hint) hint.textContent = '复制失败，请手动选择文字复制';
}
</script>
</body></html>`;
}